package demo

import demo.other.Base

/** A greeter with a personality. */
class Greeter(prefix: String) extends Base {

  def greet(name: String): String = prefix + name

  private def casualGreet(name: String): String = "hi " + name + Helper.helperValue()
}
